import { User } from '../../entities/user';
import { UserId } from '../../value-objects/ids/user-id';
import { Email } from '../../value-objects/identity/email';
import { ProjectId } from '../../value-objects/ids/project-id';

/**
 * Repository interface for managing User persistence.
 * Handles storage and retrieval of User entities by their identifiers.
 */
export interface UserRepository {
  /**
   * Finds a user by their unique identifier.
   * 
   * @param id - The unique identifier of the user.
   * @returns The user if found, null otherwise.
   */
  findById(id: UserId): Promise<User | null>;

  /**
   * Finds a user by their email address.
   * 
   * @param email - The email address to search for.
   * @returns The user if found, null otherwise.
   */
  findByEmail(email: Email): Promise<User | null>;

  /**
   * Persists a user entity (create or update).
   *
   * @param user - The user entity to save.
   * @returns A promise that resolves when the operation completes.
   */
  save(user: User): Promise<void>;

  /**
   * Stores what differs between a user as it was loaded and as it should become, and nothing else.
   *
   * A request can hold a loaded user for a while. Storing all of it would bring back what was changed in
   * between, such as administrator rights that were taken away or a password that was reset. The change is
   * therefore refused as a whole when the user is gone, or when the password, the administrator rights, the
   * email address or its verification is to be changed and no longer is what was loaded.
   *
   * @param loaded - The user as this request read it.
   * @param updated - The same user with the changes applied.
   * @returns True when the change was stored, false when it was refused.
   */
  saveChanges(loaded: User, updated: User): Promise<boolean>;

  /**
   * Returns true if at least one user exists in the repository.
   *
   * @returns True when any user record exists, false when the repository is empty.
   */
  hasAny(): Promise<boolean>;

  /**
   * Searches users by display name or email (case-insensitive), optionally excluding
   * members of a given project.
   *
   * @param query - The search string matched against displayName and email.
   * @param excludeProjectId - When provided, users already in this project are excluded.
   * @returns Up to 10 matching users.
   */
  search(query: string, excludeProjectId?: ProjectId): Promise<User[]>;

  /**
   * Returns all users in the system.
   *
   * @returns An array of all user entities.
   */
  findAll(): Promise<User[]>;

  /**
   * Hard-deletes a user by ID.
   *
   * @param id - The unique identifier of the user to delete.
   * @returns A promise that resolves when the user is deleted.
   */
  delete(id: UserId): Promise<void>;

  /**
   * Returns the count of users with isAdmin=true.
   *
   * @returns The number of admin users.
   */
  countAdmins(): Promise<number>;
}
